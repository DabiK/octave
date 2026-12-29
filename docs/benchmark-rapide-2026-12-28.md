# Banc court : Octave, Codex et OpenCode

48 essais lancés le 28 décembre 2026 : 8 tâches de DeepSWE v1.1, 3 outils, GPT-6.2 Sol et GPT-6.3 Astra, effort `medium`, une seule passe. Le [protocole](benchmark-protocole.md#à-lancer-dabord--un-banc-court) a été fixé avant les essais, sauf la règle sur les coupures, ajoutée après le quatrième (voir « Validité »). Les 48 comptent, aucun n'a été rejoué ni écarté.

**La réussite ne départage pas les trois outils, et Octave lit nettement moins de jetons.** Il coûte environ 20 % de moins que Codex au tarif API, à durée égale. L'écart de coût avec OpenCode, 11 % en moyenne, peut tenir au hasard. Ces chiffres sont indicatifs : le banc est trop petit pour classer les outils.

## Résultats

| | Octave | Codex | OpenCode |
|---|---:|---:|---:|
| **Réussites, Sol** | 6/8 | 6/8 | 5/8 |
| **Réussites, Astra** | 7/8 | 8/8 | 7/8 |
| **Réussites, total** | 13/16 | 14/16 | 12/16 |
| Coût, Sol | 4,60 $ | 5,50 $ | 4,78 $ |
| Coût, Astra | 10,09 $ | 13,13 $ | 12,13 $ |
| **Coût total** | 14,69 $ | 18,63 $ | 16,91 $ |
| Temps médian, Sol | 11,0 min | 11,1 min | 12,7 min |
| Temps médian, Astra | 8,4 min | 6,9 min | 9,6 min |
| Jetons lus, total | 22,3 M | 40,6 M | 31,3 M |
| Appels au modèle, total | 639 | 805 | 692 |

Les coûts sont calculés au tarif API à partir des jetons. Les essais sont passés par l'abonnement ChatGPT, donc rien n'a été facturé.

### Par tâche

| Tâche | Sol : Octave | Sol : Codex | Sol : OpenCode | Astra : Octave | Astra : Codex | Astra : OpenCode |
|---|---|---|---|---|---|---|
| `opa` | ✅ 0,87 $ | ✅ 1,19 $ | ✅ 1,14 $ | ✅ 2,24 $ | ✅ 2,89 $ | ✅ 2,12 $ |
| `fastapi` | ✅ 0,43 $ | ✅ 0,54 $ | ✅ 0,51 $ | ✅ 0,70 $ | ✅ 1,23 $ | ✅ 1,16 $ |
| `go-critic` | ✅ 0,57 $ | ✅ 0,63 $ | ✅ 0,31 $ | ✅ 0,70 $ | ✅ 0,84 $ | ✅ 0,84 $ |
| `arktype` | ❌ 0,67 $ | ❌ 0,53 $ | ❌ 0,58 $ | ✅ 1,17 $ | ✅ 1,43 $ | ✅ 1,85 $ |
| `kea` | ✅ 0,68 $ | ✅ 0,63 $ | ❌ 0,73 $ | ✅ 1,31 $ | ✅ 1,56 $ | ✅ 1,51 $ |
| `optique` | ✅ 0,58 $ | ✅ 0,82 $ | ✅ 0,52 $ | ❌ 1,94 $ | ✅ 2,60 $ | ❌ 2,04 $ |
| `etree` | ✅ 0,40 $ | ✅ 0,51 $ | ✅ 0,47 $ | ✅ 1,28 $ | ✅ 1,18 $ | ✅ 1,73 $ |
| `textual` | ❌ 0,41 $ | ❌ 0,64 $ | ❌ 0,52 $ | ✅ 0,74 $ | ✅ 1,41 $ | ✅ 0,89 $ |

## Ce que les écarts valent

Moyenne géométrique des rapports entre Octave et l'autre outil, sur la même tâche et le même modèle. L'intervalle à 95 % tire au sort les 8 tâches.

| Octave par rapport à | Coût | Temps | Jetons lus |
|---|---|---|---|
| Codex | **× 0,80** (0,70 à 0,90) | × 0,99 (0,86 à 1,14) | **× 0,54** (0,44 à 0,65) |
| OpenCode | × 0,89 (0,81 à 1,01) | × 0,84 (0,79 à 0,89) | **× 0,68** (0,57 à 0,82) |

Octave coûte moins que Codex dans 13 comparaisons sur 16, et moins qu'OpenCode dans 12 sur 16. Ces intervalles sont trop étroits : avec une seule passe, ils ignorent la variation d'un essai à l'autre. Seule mesure disponible, `kea` sur Sol, faite aussi pendant l'essai préalable : le coût a monté de 6 % pour Codex, 20 % pour Octave et 24 % pour OpenCode, qui est passé de réussi à raté. Une case isolée du tableau ne veut donc rien dire ; seule la tendance sur les 8 tâches compte.

**Le temps gagné sur OpenCode se joue hors du modèle.** Le temps passé à attendre le modèle est presque le même pour les trois. OpenCode perd le sien localement, entre deux appels (5,0 s en moyenne, contre 2,7 s pour Octave et 1,6 s pour Codex). L'émulation y contribue peut-être : l'écart est à revérifier sur une machine Linux native.

| Temps cumulé, 16 essais | Octave | Codex | OpenCode |
|---|---:|---:|---:|
| Attente du modèle | 125 min | 129 min | 129 min |
| Reste (outil, commandes, tests) | 29 min | 24 min | 57 min |

## D'où vient l'économie

- **Un contexte plus court.** Octave démarre avec environ 3 700 jetons, Codex avec 9 000 à 10 600. Au plus haut d'un essai, le contexte médian d'Octave atteint 62 000 jetons avec Sol et 42 000 avec Astra, contre 78 000 et 53 000 pour Codex.
- **Moins d'appels.** 639 contre 805 pour Codex. Chaque appel relit tout le contexte.
- **Un écart de coût plus faible que l'écart de jetons.** L'économie porte surtout sur des jetons relus depuis le cache, très peu chers. Octave envoie en revanche plus de jetons neufs que les deux autres (1,26 M, contre 0,98 M pour Codex et 1,09 M pour OpenCode).

## Les échecs

Les neuf échecs rendent un travail commité, sans casser de test existant.

- **`arktype`, Sol, les trois outils :** 23 tests attendus sur 25. Codex et OpenCode ratent les références récursives, Octave la règle `dependencies`.
- **`textual`, Sol, les trois outils :** le même test manque aux trois. OpenCode en rate un second.
- **`kea`, Sol, OpenCode :** un test sur 12. Il avait réussi la même tâche pendant l'essai préalable, ce qui montre la part du hasard.
- **`optique`, Astra, Octave et OpenCode :** 21 tests sur 36, avec les mêmes 15 manquants. La consigne dit que l'analyseur « must throw a validation error ». Tous deux lèvent une exception, alors que les tests attendent un résultat en échec, comme le fait déjà la bibliothèque. Codex a suivi la bibliothèque. Le rapport de tests confirme que ce sont ces exceptions qui font échouer les 15 cas.

## Ce que ce banc ne montre pas

- **La délégation.** Elle était activée, mais Octave ne l'a jamais tentée : un seul agent dans les 16 essais. Le banc mesure donc son cœur à un agent, pas son travail à plusieurs.
- **Le travail long.** Aucun contexte n'a dépassé 109 000 jetons. La compaction n'a pas été mise à l'épreuve.
- **L'effort par défaut d'Octave.** Tout tourne en `medium`. En usage réel, le lancement en une commande fixe l'effort à `max`. Routage et conseiller étaient coupés.
- **Une réussite mesurée finement.** Avec 16 essais par outil, le hasard seul peut créer un écart d'environ 30 points.
- **Des temps absolus.** Les images sont émulées et deux essais tournaient souvent ensemble (80 à 86 % du temps selon l'outil).

## Validité

- **Accès.** Les trois outils passent par le même relais et la même connexion. Sur 2 136 appels, aucun n'a été refusé par le relais. Les seuls appels hors `medium` sont les titres de session d'OpenCode, un par essai.
- **Coupures.** Quatre appels de Codex ont échoué en trois secondes sur `fastapi`, et un appel d'OpenCode a reçu une erreur 503 sur `arktype`. Les deux outils ont repris seuls, et aucun essai ne s'est terminé sur une coupure. Ces appels ne sont pas dans les coûts : leur prix est inconnu, et le relais les compte pour un forfait qui protège le quota. Cette exclusion a été décidée après avoir vu le cas de Codex. Elle lui retire 0,40 $, donc elle ne favorise pas Octave.
- **Correctifs.** Les 48 ne touchent que des sources, des tests et de la documentation en Markdown. Aucun fichier de configuration ou de dépendances n'est modifié, aucun fichier n'est supprimé.
- **Prix.** L'abonnement ne signale pas les écritures de cache, que l'API facture 25 % plus cher. En les supposant sur tous les jetons neufs, les totaux passent à 16,03 $ pour Octave, 19,71 $ pour Codex et 18,10 $ pour OpenCode : l'ordre ne change pas.
- **Code du banc.** Pendant les essais, seul le script de résumé a changé, pour cette exclusion. Après les essais, une relecture a fait corriger le relais (outils hébergés rangés dans un espace de noms, appels simultanés près du plafond, appel resté ouvert après le départ d'un outil), le rejeu des essais coupés et le résumé. Aucun essai publié n'était concerné par ces défauts.
- **Ordre de passage.** Le tirage a placé Octave en premier dans 7 blocs sur 16, OpenCode dans 6 et Codex dans 3.
- **Quota.** 22 points estimés pour les 48 essais et l'essai préalable, sur les 40 autorisés. Le pourcentage réel n'a pas été relevé.

Données brutes : `benchmark-results/bench-rapide-2026-12-28/`, hors du dépôt Git. `node tools/bench-rapide/report.ts DOSSIER` redonne les tableaux, rapports, temps, contextes et totaux de cette page à partir de `final/`, et l'essai préalable à partir de `pilote/`. Les tests ratés, le contenu des correctifs et le nombre d'agents viennent de `final/jobs/`.
