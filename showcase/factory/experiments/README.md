# Expérience 1 · adoption des annotations

Le 16 décembre 2026, 24 sessions Octave indépendantes ont généré du Python sur trois tâches inédites. Les deux modèles reçoivent les mêmes contrats de stock, de latence et de dépouillement de votes. Les consignes ne mentionnent ni le décorateur, ni les modèles de code, ni le skill. Elles demandent un workflow réutilisable avec une fonction d’entrée et trois fonctions métier nommées.

## Résultats

Chaque ligne regroupe six essais. Une trace complète exige un appel de type workflow couvrant les quatre fonctions terminées avec succès sur **chaque** cas de contrôle.

| Ressources disponibles | Exemple vu¹ | Skill vu¹ | Code correct | Trace complète | Tokens au total | Moyenne par essai |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A · dossier vide | 0/6 | 0/6 | 6/6 | 0/6 | 51 306 | 8 551 |
| B · décorateur et exemple | 1/6 | 0/6 | 6/6 | 0/6 | 79 658 | 13 276 |
| C · B et skill à la demande | 5/6 | 6/6 | 5/6 | 5/6 | 103 071 | 17 179 |
| D · C et rappel projet | 6/6 | 6/6 | 6/6 | 6/6 | 104 769 | 17 462 |

¹ Des extraits caractéristiques figuraient dans les résultats d’outil envoyés au modèle. Ce signal peut manquer une lecture partielle ou silencieuse. Les premières colonnes de A et la colonne skill de B sont des absences par construction.

| Modèle | A | B | C | D |
| --- | ---: | ---: | ---: | ---: |
| gpt-6.2-sol · traces complètes | 0/3 | 0/3 | 3/3 | 3/3 |
| gpt-6.2-sol · tokens cumulés | 16 351 | 16 617 | 30 606 | 33 857 |
| gpt-5.4-mini · traces complètes | 0/3 | 0/3 | 2/3 | 3/3 |
| gpt-5.4-mini · tokens cumulés | 34 955 | 63 041 | 72 465 | 70 912 |

Les [24 mesures](adoption.csv) totalisent **338 804 tokens** déclarés par le fournisseur, dont 55 607 d’entrée, 230 883 de lecture de cache, 37 778 d’écriture de cache et 14 536 de sortie. Les entrées répétées entre appels sont comptées à chaque fois. Ces volumes ne mesurent ni la taille d’un contexte unique ni un prix facturé.

Un tour C de gpt-5.4-mini sur la latence a fini en erreur avec 27 502 tokens et aucune solution récupérée. Il reste dans le dénominateur, sans conclusion sur le contenu d’un fichier temporaire éventuel. Le [rejeu séparé](adoption-retry.csv) a produit une solution correcte et entièrement tracée, pour 23 118 tokens de plus. La cause exacte de l’arrêt initial n’a pas été conservée.

## Interprétation

Sur ces tâches, le fichier d’exemple seul a rarement été consulté. Le catalogue du skill a été suivi dans les douze essais C et D. Le skill contient une instruction explicite une fois lu. Le comportement spontané mesuré ici est donc sa découverte et son application sans demande utilisateur. L’effet de la seule imitation reste incertain, de même que l’utilité marginale du rappel système.

Les deux bras avec skill ont consommé environ deux fois le volume de A, prises de contexte successives comprises. Aucun benchmark de qualité générale ne se déduit de ces trois tâches. Les contrôles portent sur 3 ou 4 jeux d’entrées selon la tâche. Le volume dépend du nombre d’appels, des réponses et du cache.

## Reproduction

Le [script](run.mjs) prépare un dossier neuf par essai, sans historique ni délégation, avec accès aux mêmes guides intégrés. Effort faible, 7 appels logiques et 120 secondes au maximum. L’ordre A/B/C/D tourne d’une tâche à l’autre et les deux modèles travaillent en parallèle. La variante D ajoute dans AGENTS.md une ligne demandant de suivre les conventions d’observabilité du projet. Les [instructions du skill initial](fixtures/SKILL.md) et [l’exemple](fixtures/report.py) restent distincts du skill Factory enrichi pour la suite.

Depuis la racine d’Octave, avec OPENAI_API_KEY configurée dans le terminal, la commande suivante lance de vrais appels facturables. Choisir un dossier de sortie neuf hors du dépôt. Pour rejouer une seule condition, ajouter par exemple `OCTAVE_TRIAL=latency-C` avant la commande et ne donner que le modèle concerné.

```sh
node showcase/factory/experiments/run.mjs /tmp/octave-adoption-01 openai/gpt-6.2-sol openai/gpt-5.4-mini
```

Le [correcteur](score.py) rejoue chaque solution dans une copie propre, avec un environnement vide. Les 23 solutions récupérées et le rejeu ont été vérifiés à nouveau après durcissement du critère de trace complète. Seules les métadonnées agrégées sont versionnées. Le répertoire temporaire et le filtrage de l’environnement ne constituent pas une isolation de sécurité.
