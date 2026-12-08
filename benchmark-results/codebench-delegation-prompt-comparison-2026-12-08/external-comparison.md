# Comparaison exploratoire avec les traces Codex et OpenCode

Aucun nouveau candidat externe : trois répétitions archivées de chaque CLI, toutes résolues16/16. HOME/bash est la baseline principale de la modification du prompt. Les systèmes, outils, environnements et niveaux de capture natifs diffèrent ; ce tableau décrit les résultats observés, sans isoler un effet du harness. Préflights exclus.

## Temps, tokens et coûts normalisés

| Lot | Résolus / essais | Temps agent s : médiane [min–max], n | Somme agent s (n) | Entrée totale : médiane | Sortie raisonnement compris : médiane | Coût off-peak : médiane / somme USD (n) |
|---|---:|---|---:|---:|---:|---|
| Codex archivé | 3/3 | 136.821 [130.727–142.382], n=3 | 409.929 (n=3) | 225698 | 9959 | 0.010937568 / 0.034495860 (n=3) |
| OpenCode archivé | 3/3 | 162.814 [115.158–422.571], n=3 | 700.544 (n=3) | 360685 | 11019 | 0.013166118 / 0.053914242 (n=3) |
| HOME/bash | 3/3 | 511.112 [424.159–825.411], n=3 | 1760.681 (n=3) | 625243 | 28858 | 0.027679926 / 0.094085544 (n=3) |
| Nouvelles consignes | 3/3 | 648.560 [570.951–857.304], n=3 | 2076.814 (n=3) | 753107 | 28433 | 0.026799390 / 0.082929480 (n=3) |

Les sommes partielles ne sont pas un delta du lot de trois essais. Les coûts sont calculés par essai, puis agrégés ; aucun coût ne vient de médianes de compteurs. Le scénario peak double chaque composant et reste séparé dans [costs.md](costs.md). Facture Go inconnue.

### Distributions et sommes des compteurs

| Lot / mesure | Médiane [min–max], n | Somme |
|---|---|---:|
| Codex archivé / agentSeconds | 136.821 [130.727–142.382], n=3 | 409.929 |
| Codex archivé / setupSeconds | 0.248 [0.215–0.263], n=3 | 0.727 |
| Codex archivé / graderSeconds | 208.610 [190.867–218.127], n=3 | 617.604 |
| Codex archivé / freshInput | 30732 [27682–37384], n=3 | 95798 |
| Codex archivé / cacheRead | 198016 [182656–405248], n=3 | 785920 |
| Codex archivé / inputIncludingCache | 225698 [213388–442632], n=3 | 881718 |
| Codex archivé / outputIncludingReasoning | 9959 [9633–10022], n=3 | 29614 |
| Codex archivé / reasoning | 4494 [4357–5160], n=3 | 14011 |
| Codex archivé / modelCalls | ? [?–?], n=0 | ? |
| Codex archivé / toolCalls | 20 [13–21], n=3 | 54 |
| Codex archivé / agentsObserved | 1 [1–1], n=3 | 3 |
| OpenCode archivé / agentSeconds | 162.814 [115.158–422.571], n=3 | 700.544 |
| OpenCode archivé / setupSeconds | 0.188 [0.167–0.628], n=3 | 0.984 |
| OpenCode archivé / graderSeconds | 185.679 [183.850–187.597], n=3 | 557.125 |
| OpenCode archivé / freshInput | 37229 [26881–64285], n=3 | 128395 |
| OpenCode archivé / cacheRead | 323456 [289408–630400], n=3 | 1243264 |
| OpenCode archivé / inputIncludingCache | 360685 [316289–694685], n=3 | 1371659 |
| OpenCode archivé / outputIncludingReasoning | 11019 [6499–34024], n=3 | 51542 |
| OpenCode archivé / reasoning | 8197 [4427–30546], n=3 | 43170 |
| OpenCode archivé / modelCalls | 18 [17–21], n=3 | 56 |
| OpenCode archivé / toolCalls | 26 [19–34], n=3 | 79 |
| OpenCode archivé / agentsObserved | 1 [1–1], n=3 | 3 |
| HOME/bash / agentSeconds | 511.112 [424.159–825.411], n=3 | 1760.681 |
| HOME/bash / setupSeconds | 0.289 [0.183–0.296], n=3 | 0.768 |
| HOME/bash / graderSeconds | 242.156 [217.394–291.184], n=3 | 750.734 |
| HOME/bash / freshInput | 58185 [49371–83064], n=3 | 190620 |
| HOME/bash / cacheRead | 575872 [545792–1565184], n=3 | 2686848 |
| HOME/bash / inputIncludingCache | 625243 [603977–1648248], n=3 | 2877468 |
| HOME/bash / outputIncludingReasoning | 28858 [22178–44684], n=3 | 95720 |
| HOME/bash / reasoning | 21356 [12964–32374], n=3 | 66694 |
| HOME/bash / modelCalls | 38 [36–53], n=3 | 127 |
| HOME/bash / toolCalls | 49 [46–70], n=3 | 165 |
| HOME/bash / agentsObserved | 2 [2–2], n=3 | 6 |
| Nouvelles consignes / agentSeconds | 648.560 [570.951–857.304], n=3 | 2076.814 |
| Nouvelles consignes / setupSeconds | 1.414 [0.354–2.637], n=3 | 4.405 |
| Nouvelles consignes / graderSeconds | 305.711 [239.712–338.949], n=3 | 884.372 |
| Nouvelles consignes / freshInput | 51337 [46675–66164], n=3 | 164176 |
| Nouvelles consignes / cacheRead | 706432 [679680–1074048], n=3 | 2460160 |
| Nouvelles consignes / inputIncludingCache | 753107 [731017–1140212], n=3 | 2624336 |
| Nouvelles consignes / outputIncludingReasoning | 28433 [24911–31527], n=3 | 84871 |
| Nouvelles consignes / reasoning | 19222 [18359–20403], n=3 | 57984 |
| Nouvelles consignes / modelCalls | 29 [25–61], n=3 | 115 |
| Nouvelles consignes / toolCalls | 38 [28–61], n=3 | 127 |
| Nouvelles consignes / agentsObserved | 1 [1–2], n=3 | 4 |

## Chaque essai : exécution, usages et validation

| Lot / run | Agent / setup / grader s | Frais / cache lu / entrée totale | Sortie incl.raisonnement | Calls / outils / agents observés | Qualité |
|---|---|---|---:|---|---|
| HOME/bash/1 | 825.411/0.183/217.394 | 83064/1565184/1648248 | 44684 | 53/70/2 | resolved 16/16 |
| HOME/bash/2 | 511.112/0.296/291.184 | 58185/545792/603977 | 28858 | 38/46/2 | resolved 16/16 |
| HOME/bash/3 | 424.159/0.289/242.156 | 49371/575872/625243 | 22178 | 36/49/2 | resolved 16/16 |
| Nouvelles consignes/1 | 648.560/1.414/305.711 | 46675/706432/753107 | 24911 | 29/28/1 | resolved 16/16 |
| Nouvelles consignes/2 | 570.951/2.637/239.712 | 51337/679680/731017 | 28433 | 25/38/1 | resolved 16/16 |
| Nouvelles consignes/3 | 857.304/0.354/338.949 | 66164/1074048/1140212 | 31527 | 61/61/2 | resolved 16/16 |
| Codex archivé/1 | 136.821/0.215/208.610 | 37384/405248/442632 | 9959 | ?/13/1 | resolved 16/16 |
| Codex archivé/2 | 130.727/0.248/218.127 | 30732/182656/213388 | 9633 | ?/20/1 | resolved 16/16 |
| Codex archivé/3 | 142.382/0.263/190.867 | 27682/198016/225698 | 10022 | ?/21/1 | resolved 16/16 |
| OpenCode archivé/1 | 115.158/0.167/185.679 | 26881/289408/316289 | 6499 | 17/19/1 | resolved 16/16 |
| OpenCode archivé/2 | 422.571/0.188/183.850 | 64285/630400/694685 | 34024 | 21/34/1 | resolved 16/16 |
| OpenCode archivé/3 | 162.814/0.628/187.597 | 37229/323456/360685 | 11019 | 18/26/1 | resolved 16/16 |

### Qui délègue et qui relance des contrôles

| Lot / run | Délégation observée | Tests et reprises observés | Référence |
|---|---|---|
| HOME/bash/1 | un worker ; départ avant enquête enR1/R3, après5lectures enR2 | worker30+17, voisins427, suite1975 ; principal reprend manuels+30tests sans modification | [diagnostic conservé](../../docs/research/2026-12-08-ansible-validation-decisions.md) |
| HOME/bash/2 | un worker ; départ avant enquête enR1/R3, après5lectures enR2 | worker16+13 ; principal répète16 puis trouve un écart de type, modifie et revalide utilement | [diagnostic conservé](../../docs/research/2026-12-08-ansible-validation-decisions.md) |
| HOME/bash/3 | un worker ; départ avant enquête enR1/R3, après5lectures enR2 | worker31et17, échecs voisins comparés à la base ; principal répète26tests et ajoute des variantes | [diagnostic conservé](../../docs/research/2026-12-08-ansible-validation-decisions.md) |
| Nouvelles consignes/1 | 0worker(s), délégation initiale=False | voir classification des validations et versions | [validation.md](validation.md) |
| Nouvelles consignes/2 | 0worker(s), délégation initiale=False | voir classification des validations et versions | [validation.md](validation.md) |
| Nouvelles consignes/3 | 1worker(s), délégation initiale=False | voir classification des validations et versions | [validation.md](validation.md) |
| Codex archivé/1 | aucun subagent observé, principal seul dans la capture | test_vars.py18 puis variable_manager+YAML13; aucune suite complète observée | [events.jsonl](../codebench-native-correction-codex-repeats-2026-12-07/01-correction-codex-1/events.jsonl), lignes 34,48 |
| Codex archivé/2 | aucun subagent observé, principal seul dans la capture | test_vars.py18 ; une commande partiellement illisible à la ligne27; aucune suite complète observée | [events.jsonl](../codebench-native-correction-codex-repeats-2026-12-07/02-correction-codex-2/events.jsonl), lignes 43 |
| Codex archivé/3 | aucun subagent observé, principal seul dans la capture | test_vars.py18 puis variable_manager8; aucune suite complète observée | [events.jsonl](../codebench-native-correction-codex-repeats-2026-12-07/03-correction-codex-3/events.jsonl), lignes 47,59 |
| OpenCode archivé/1 | aucun subagent observé, principal seul dans la capture | sélecteur . invalide puis test_vars.py16 ; manager+YAML13; aucune suite complète observée | [events.jsonl](../codebench-native-correction-opencode-repeats-2026-12-07/01-correction-opencode-1/events.jsonl), lignes 35,38,47 |
| OpenCode archivé/2 | aucun subagent observé, principal seul dans la capture | test_vars.py16 puis3fichiers29, recouvrement des16tests; aucune suite complète observée | [events.jsonl](../codebench-native-correction-opencode-repeats-2026-12-07/02-correction-opencode-2/events.jsonl), lignes 63,73 |
| OpenCode archivé/3 | aucun subagent observé, principal seul dans la capture | test_vars.py16 ; sélecteur répertoirevars invalide ; manager+YAML13; aucune suite complète observée | [events.jsonl](../codebench-native-correction-opencode-repeats-2026-12-07/03-correction-opencode-3/events.jsonl), lignes 34,53,56 |

La contre-vérification ciblée du principal est acceptable selon la précision de Dabi ; recouvrement ne signifie pas automatiquement défaut. OpenCodeR2 a une reprise avec recouvrement :16tests puis un ensemble de29 qui contient ces16. Les suites élargies ne sont pas assimilées en bloc à des répétitions pures.

## Fiabilité des traces et normalisation

Codex ne rapporte pas de nombre d’appels modèle dans ces archives ; il reste inconnu. Sa ligne27R2 est JSONL malformée. OpenCodeR2 conserve une ligne13malformée mais son export final accepté remplace les compteurs stream partiels. Les six captures ne montrent pas de subagent ; elles ne donnent pas la même attestation d’exhaustivité que LocalTrace. Les originaux ne sont ni réparés ni modifiés.

Les inputs Codex incluent déjà le cache : frais=input−cachelu. OpenCode sépare le raisonnement de sa sortie : sortie totale=output+reasoning. Pi/Codex incluent déjà le raisonnement dans output. Les coûts directs normalisés reposent sur ces conversions, à tarif commun et cache observé supposé fixe ; ils ne sont pas une facture ni la preuve d’un routage/cache identique en appel direct. [Calcul public détaillé](costs.md).

[JSON complet avec métriques natives, identités de campagne et hashes](external-comparison.json).
