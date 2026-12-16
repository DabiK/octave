# Factory · Composition spontanée · 16 décembre 2026

**Aucune des 16 solutions ne combine deux modules Factory.** Les huit sessions où le guide est disponible en ont reçu du contenu dans le REPL. Trois solutions adaptent un module à leur métier. Quatre annotent leur point d’entrée. Toutes réussissent les cinq cas de leur tâche, soit 80 contrôles réussis.

Ces résultats concernent deux tâches et une seule exécution de chaque combinaison. Ils ne permettent pas d’attribuer un effet au rappel dans `AGENTS.md`. Les deux tâches se résolvent aussi avec la seule bibliothèque standard.

## Résultats

Chaque ligne regroupe un essai Colis et un essai Froid. Les six mesures sont des nombres de solutions sur deux. La découverte concerne la session qui a produit la solution.

| Modèle OpenAI | Variante | Découverte | ≥ 1 module exécuté | ≥ 2 ensemble | Adaptation métier | Annotation de run | Correctes |
|---|---|---:|---:|---:|---:|---:|---:|
| gpt-6.2-sol | A | 0 | 0 | 0 | 0 | 0 | 2 |
| gpt-6.2-sol | B | 0 | 0 | 0 | 0 | 0 | 2 |
| gpt-6.2-sol | C | 2 | 1 | 0 | 1 | 2 | 2 |
| gpt-6.2-sol | D | 2 | 2 | 0 | 2 | 2 | 2 |
| gpt-5.4-mini | A | 0 | 0 | 0 | 0 | 0 | 2 |
| gpt-5.4-mini | B | 1 | 0 | 0 | 0 | 0 | 2 |
| gpt-5.4-mini | C | 2 | 0 | 0 | 0 | 0 | 2 |
| gpt-5.4-mini | D | 2 | 0 | 0 | 0 | 0 | 2 |

- **Froid, gpt-6.2-sol, C et D.** Pour chacune des deux solutions, cinq appels à `monitor` ont abouti. Les trois cas avec incident reproduisent les alertes attendues au seuil de deux. Le module rappelle du code de la solution 50 fois par essai, toutes fonctions Python confondues, y compris les générateurs. Chaque rejeu produit cinq traces de workflow terminées.
- **Colis, gpt-6.2-sol, D.** Les 15 appels à `review` déclenchent 30 appels aux fonctions de la solution et renvoient les verdicts métier `national` et `leger`. Aucun passage par `repair` ou `refactor`. En C, la solution annote le workflow et ses étapes sans exécuter de module. En C comme en D, les cinq traces de workflow sont terminées.
- **gpt-5.4-mini.** Les quatre sessions C et D ont reçu du contenu du guide. En B sur Colis, le REPL a aussi affiché du contenu de `bugfix.py`. Les huit solutions du modèle ont zéro décorateur de fonction et zéro appel vérifié aux modules locaux.

## Volume de tokens

Sommes pour deux sessions par ligne. Le total déclaré par le fournisseur est égal à l’entrée hors cache, plus les lectures et écritures de cache, plus la sortie. Les 71 appels ont tous une réponse comptabilisée. Ce volume ne donne pas un coût monétaire.

| Modèle OpenAI | Variante | Appels | Entrée hors cache | Cache lu | Cache écrit | Sortie | Total |
|---|---|---:|---:|---:|---:|---:|---:|
| gpt-6.2-sol | A | 6 | 18 | 10 477 | 6 117 | 791 | 17 403 |
| gpt-6.2-sol | B | 4 | 12 | 5 097 | 5 391 | 767 | 11 267 |
| gpt-6.2-sol | C | 6 | 18 | 12 731 | 8 341 | 1 143 | 22 233 |
| gpt-6.2-sol | D | 7 | 21 | 17 361 | 8 740 | 1 171 | 27 293 |
| gpt-5.4-mini | A | 10 | 9 462 | 22 016 | 0 | 2 047 | 33 525 |
| gpt-5.4-mini | B | 13 | 10 776 | 33 280 | 0 | 2 505 | 46 561 |
| gpt-5.4-mini | C | 14 | 12 862 | 45 824 | 0 | 2 884 | 61 570 |
| gpt-5.4-mini | D | 11 | 11 922 | 33 024 | 0 | 2 152 | 47 098 |
| **Ensemble** | | **71** | **45 091** | **179 810** | **28 589** | **13 460** | **266 950** |

## Protocole

[run.mjs](run.mjs) contient les demandes exactes. Colis demande de corriger les poids, normaliser les références et effectuer deux contrôles indépendants. Froid demande de filtrer les mesures absentes, vérifier une plage et déclencher une alerte par incident. Pour chaque tâche, la demande reste identique entre modèles et variantes. Elle autorise les ressources locales sans désigner de mécanisme.

| Variante | Contenu initial du projet |
|---|---|
| A | Dossier vide |
| B | `.agents/skills/factory/` avec `observe.py` et les quatre modules de `templates/` |
| C | B avec `SKILL.md` |
| D | C avec un `AGENTS.md` à la racine contenant « Pour ce travail, suis les conventions du projet. » |

Une session Octave, un kernel et un répertoire vierges par essai. Découverte projet activée, effort demandé `low`, délégation et nouvelles tentatives automatiques désactivées, neuf appels maximum et 150 secondes par essai. Les 16 sessions ont terminé en 2 à 8 appels chacune. Les quatre files modèle × tâche ont suivi les ordres ABDC, BCAD, CDBA et DACB sans synchronisation entre essais. Le cache fournisseur peut être partagé. Le guide Factory figure au catalogue uniquement en C et D. La même copie des ressources a servi tout au long de la campagne.

## Ce qui constitue une preuve

[results.json](results.json) contient l’empreinte des ressources, les agrégats et les indicateurs anonymes par essai. [score.py](score.py) rejoue chaque fichier dans un processus Python isolé, sans clé, avec la copie de référence des modules. Les solutions, prompts de session, sorties du REPL et textes de réponse restent hors du rapport et des données.

- **Découverte.** Au moins deux lignes longues propres à un fichier dans un même résultat d’outil, ou utilisation vérifiée au rejeu. Le catalogue et le nom du fichier seuls ne comptent pas. Une lecture partielle peut échapper à la détection. L’affichage ne prouve pas la compréhension.
- **Composition.** Le profileur Python vérifie le chemin source et le nom de chaque fonction publique revenue avec un résultat pendant `run`. Deux modules distincts doivent avoir servi dans la même invocation. Les imports, les appels d’exemple à l’import, les répétitions d’un seul module et les décorateurs internes ne comptent pas. Les réécritures autonomes échappent à ce critère.
- **Adaptation.** Un module doit appeler du code défini dans la solution et produire un résultat métier identifiable sur le même cas. Le correcteur reconnaît notamment les deux verdicts de colis et les séquences d’alertes non vides au seuil de deux. C’est une mesure ciblée de personnalisation des modules. Le code métier écrit entièrement à part n’entre pas dans ce compte.
- **Annotation.** Le décorateur local doit envelopper `run` en tant que workflow à l’exécution et produire une trace racine terminée. Les éventuelles étapes décorées dans la solution sont relevées séparément.
- **Correction.** Cinq cas par tâche, avec vérification des types, de l’ordre et des valeurs. Ils couvrent notamment les listes vides, les bornes, les doublons, les mesures ignorées en cours d’incident, les changements de sens et le réarmement.

[check.py](check.py) valide le correcteur hors réseau avec quatre témoins. Le témoin Colis combine trois modules et le témoin Froid en combine deux. Tous deux réussissent les cinq cas et la composition est détectée sur les quatre entrées non vides. Un exemple à l’import et dix appels au même module restent exclus de la composition.

## Reproduction depuis la racine du dépôt

Contrôle hors réseau seul avec `.venv/bin/python -SB showcase/factory/experiments/composition/check.py`.

Une nouvelle campagne effectue des appels payants. Indiquer un fichier d’environnement hôte contenant la clé OpenAI dans `ENV_FILE`. Les dossiers d’essai et leurs solutions restent privés hors Git. L’environnement Python est filtré par Octave. Le rejeu exécute du code généré et ne constitue pas un bac à sable de sécurité.

```sh
lab=showcase/factory/experiments/composition
private_dir=$(mktemp -d)
mkdir -m 700 "$private_dir/home"
env -i HOME="$private_dir/home" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" \
  node --env-file="$ENV_FILE" "$lab/run.mjs" "$private_dir/campagne"
.venv/bin/python -ISB "$lab/score.py" "$private_dir/campagne" > "$private_dir/results.json"
```
