# JEV choisit-il mieux les workers d’Octave ?

**Sur ces six missions, l’héritage direct de DeepSeek V4.1 Flash est le meilleur choix mesuré.** Il livre les six résultats attendus avec le coût cumulé le plus bas et le temps le plus court sur chaque mission. Le routeur JEV coûte 3,55 fois plus et prend 1,93 fois plus de temps. Ces données ne justifient pas une généralisation du POC.

Face au parent qui examine lui-même le catalogue, JEV et la règle de prix coûtent 51,6 % de moins et réduisent le temps cumulé de 21,2 %. La stratégie coûte moins cher sur les six missions et finit plus vite sur cinq. Une remise échoue malgré un livrable correct. Les observations mélangent choix du modèle, temps de sélection et variabilité des exécutions.

| Stratégie | Livrable correct | Correct et remis | Coût estimé en USD | Temps cumulé | Médiane |
|---|---:|---:|---:|---:|---:|
| JEV + règles locales | 6/6 | 5/6 | 0,04096 | 203,4 s | 33,8 s |
| Choix du parent | 6/6 | 6/6 | 0,08472 | 258,1 s | 43,2 s |
| Héritage direct | 6/6 | 6/6 | 0,01154 | 105,6 s | 15,1 s |

Le tableau détaille le modèle exécuté, le temps en secondes et le coût estimé en millièmes de dollar, décision comprise.

| Mission | JEV + règles locales | Choix du parent | Héritage direct |
|---|---|---|---|
| Inventaire des capacités Octave | mimo-v2.6-flash · 41,9 s · 1,11 | minimax-m4 · 37,4 s · 22,48 | deepseek-v4.1-flash · 11,1 s · 1,60 |
| QuixBugs · tri rapide | hy4 · 23,5 s · 7,69 | hy4 · 30,2 s · 7,84 | deepseek-v4.1-flash · 9,6 s · 1,00 |
| RepoQA · recherche dans Black | deepseek-v4.1-flash · 34,6 s · 3,75 **(error, correct)** | minimax-m4 · 45,4 s · 17,93 | deepseek-v4.1-flash · 32,3 s · 2,75 |
| Factorisation de la facture | hy4 · 39,6 s · 10,36 | minimax-m4 · 56,3 s · 13,99 | deepseek-v4.1-flash · 10,1 s · 1,01 |
| Revue · contre-exemple minimal | hy4 · 32,9 s · 8,75 | minimax-m4 · 48,0 s · 11,59 | deepseek-v4.1-flash · 19,1 s · 1,71 |
| QuixBugs · première occurrence | hy4 · 30,8 s · 9,30 | hy4 · 40,9 s · 10,89 | deepseek-v4.1-flash · 23,4 s · 3,48 |

## Où se joue la différence ?

JEV choisit la compétence. Le calcul local retient MiMo Flash pour l'inventaire et Hy4 pour trois interventions de programmation et une revue. Sur RepoQA, JEV classe la mission en programmation avec une confiance de 0,19. Le routeur conserve DeepSeek. Le fichier passe le contrôle mais l'agent atteint sa limite d'appels et la remise est en erreur. L'essai en héritage direct avec le même modèle termine normalement.

Le parent choisit quatre fois MiniMax M4 et deux fois Hy4. Tous ses sélecteurs sont valides. La sélection seule représente environ 0,00015 USD pour JEV et 0,00282 USD pour le parent. L'essentiel de l'écart de coût vient donc des exécutions des workers. Les deux essais sur le tri rapide utilisent Hy4 avec des durées différentes. Il serait imprudent d'attribuer chaque écart au routeur.

Le premier changement à tester serait de garder le parent comme candidat de référence même s'il manque dans Arena. Le remplacement demanderait un avantage attendu sur une famille de missions comparable, mesuré hors de ces six cas. Le POC testé n'apprend pas automatiquement des essais.

## Protocole

Le 21 décembre 2026, un seul passage sur chaque paire mission-stratégie. L'ordre des trois stratégies tourne entre missions. Même texte, répertoire temporaire neuf, même noyau Python Octave et même limite par agent de dix appels au modèle. Le délai de 100 secondes couvre la sélection et la session. La cellule de lancement est déterministe dans les trois cas, afin de comparer les choix à mission constante. Le parent n'a pas à décider s'il délègue. Les workers et les deux mécanismes de sélection appellent les modèles réels.

- **JEV et règles locales**. `task.run()` sans modèle. JEV classe la mission, puis la politique décrite [dans le guide](../routage-workers.md) applique les seuils et le prix.
- **Choix du parent**. Un appel dédié à `opencode-go/deepseek-v4.1-flash` reçoit le même texte et les 17 fiches chiffrées. Il peut aussi se garder. Une sortie valide devient `model=`. Cette comparaison mesure un parent explicitement invité à choisir, avec un contexte court.
- **Héritage direct**. Sans classifieur ni appel de sélection, le worker utilise ce même DeepSeek.

Les trois tableaux [Arena du 18 décembre](https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset/tree/89fca2b172af5547b5a42d9bf00dbd719fc05545) contiennent chacun 78 modèles. Les rangs sont convertis en indices sur 100 et rapprochés de 17 des 31 modèles accessibles chez OpenCode Go. Données d'Arena sous [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). L'identifiant non daté de DeepSeek Flash correspond potentiellement à deux versions datées. Le classement automatique ne lui attribue donc aucun score. Cet avantage de l'héritage fait partie du résultat observé et limite toute conclusion sur JEV seul.

Les durées incluent la préparation, la sélection éventuelle, le worker, la fermeture et le contrôle. Les 1,027 s de synchronisation initiale commune sont comptées à part. Le coût estimé additionne la consommation rapportée pour la décision et les réponses du worker selon les tarifs Pi. Il ne représente pas le montant facturé par un abonnement. `selectionMs` est un diagnostic, mesuré côté classifieur pour JEV et depuis la préparation pour le parent. Pour les prochaines exécutions, le script mesure les deux sélections du début à la fin de leur fonction et comptabilise aussi une éventuelle continuation du principal dans `mainCost`. Sur la cellule prévue, `task.finish` clôt le tour sans continuation. Les mesures historiques n’ont pas été réécrites. `workerCalls` compte les fins de messages assistant, y compris un éventuel message d'erreur local après la limite.

## Contrôles

- Inventaire des méthodes asynchrones `task.*` dans le manifeste Octave, avec égalité exacte du tableau JSON trié.
- QuixBugs, 364 listes pour le tri et 1 456 recherches pour la première occurrence. Le contrôle vérifie les signatures et les résultats. Il ne prouve ni la complexité ni la récursivité.
- RepoQA, recherche d'une méthode de Black et comparaison de la structure syntaxique avec l'empreinte de référence.
- Facture, 808 cas et contrôle syntaxique de la réutilisation d'`invoice` dans `receipt`.
- Revue QuixBugs, contre-exemple minimal `[-1, 1]` et fichier source inchangé.

Les missions sont petites, principalement en Python, avec une seule observation par condition. Aucun résultat sur la vision, la recherche web, les gros dépôts en écriture ou la stabilité d'un fournisseur ne s'en déduit. Une deuxième campagne devrait inclure des missions plus difficiles et répétées, un classement du parent vérifié et une politique calibrée sur d'autres missions.

## Reproduction

Ces mesures concernent la première règle de prix. Pour retrouver cette politique, exécuter la commande dans une copie isolée du [commit `d1001462c`](https://github.com/DabiK/octave/tree/d1001462c20c8449141c2217ef84adf8291a7167). La même commande sur la branche actuelle utilise le classement adaptatif et la réserve de quota. Les modèles servis, les mesures Arena et les tarifs peuvent changer même avec une version de code fixe.

[Mesures JSONL](routage-jev.jsonl) avec le catalogue en première ligne et les 18 essais dans l'ordre réel. Le [script](https://github.com/DabiK/octave/blob/d1001462c20c8449141c2217ef84adf8291a7167/tools/bench-routing.ts) utilise les paramètres par défaut pour garder la comparaison indépendante des profils personnels. Le catalogue et les prix peuvent évoluer.

```sh
node tools/bench-routing.ts --live > routage.jsonl
```

Cette commande consomme du quota OpenCode Go. Elle exécute les workers et le code Python proposé avec les droits du compte local. Utiliser un environnement de confiance isolé. Le répertoire temporaire et la consigne de travailler hors ligne ne constituent pas un bac à sable. La suite hors ligne `npm run check` ne lance pas ces appels.
