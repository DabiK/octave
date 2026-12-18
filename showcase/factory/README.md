# Atelier Octave

Une cellule lance un ou plusieurs exercices. Le chat peut avancer pendant que chaque contrôleur enchaîne diagnostic, modification, validation, revue et livraison. Le [guide local](.agents/skills/factory/SKILL.md) est découvert quand Octave travaille dans ce dossier. Le cœur d’Octave et les outils exposés au modèle restent inchangés.

## Essayer dans le chat

Ouvrir une nouvelle session web dans `showcase/factory` ou lancer depuis la racine du dépôt préparé avec Node 24, `npm ci` et `npm run setup:python` sur macOS ou Linux.

```sh
(cd showcase/factory && node --env-file-if-exists=../../.env.local ../../src/cli.ts --chat)
```

Le chat utilise le modèle configuré. Les rôles internes utilisent des réponses scénarisées par défaut. Essayer ces deux messages successifs.

> Avec le guide factory, lance en parallèle dans une seule cellule trois exercices hors réseau, mergesort, find_first_in_sorted et max_sublist_sum. Utilise des identifiants inédits et --pace 3. Rends-moi la main immédiatement.

> Calcule 37 × 17 en Python et donne-moi l’étape actuelle de chaque exercice sans attendre leur fin.

Pour lancer un seul exercice directement dans une cellule `python_repl` du dossier de l’atelier, le code suivant suffit.

```python
import sys, shlex
job = await process.start(shlex.join([sys.executable, "factory.py", "run", "tri-01", "quicksort", "--pace", "2"]))
await job.notify_on_exit()
```

La commande s’exécute en dehors du tour. L’avis de fin est destiné à l’agent qui l’a demandé, à sa prochaine inférence. Il ne déclenche aucun réveil. Un arrêt du kernel peut tuer le processus. Une nouvelle session retrouve les données via `list` et `inspect`, même sans la variable `job`.

## Reproduire sans modèle

Depuis la racine du dépôt, ces commandes préparent une pause, lisent le fichier produit, terminent le workflow puis rejouent uniquement la revue et la livraison.

```sh
atelier() { .venv/bin/python showcase/factory/factory.py "$@"; }
atelier run tri-02 quicksort --pause-after implement
atelier inspect tri-02 --detail implement
atelier resume tri-02
atelier inspect tri-02 --detail deliver
atelier resume tri-02 --from review
atelier list
```

Pour provoquer une vraie erreur, fournir le fichier d’origine comme candidat. La première commande doit échouer à la validation.

```sh
atelier run faute invoice --candidate showcase/factory/cases/refactor/invoice.py
atelier inspect faute --detail validate
atelier resume faute --from implement
```

Le fichier est copié dans la base dès le lancement. Une simple reprise conserve le candidat. Un retour explicite à `implement` redonne la main à l’auteur avec le dernier échec de validation ou de revue. Ajouter `--candidate mon-fichier.py` pour soumettre une autre version. En mode scénarisé, le relecteur vérifie un motif de la réponse témoin. Il peut refuser une solution équivalente.

## Essayer deux rôles réels

Dans un terminal où `OPENAI_API_KEY` est déjà définie, avec la fonction `atelier` ci-dessus, remplacer le modèle si nécessaire.

```sh
atelier run facture-01 invoice --live openai/gpt-6.2-sol
atelier inspect facture-01 --detail all
```

Ces appels sont facturables. Chaque rôle ouvre une nouvelle `AgentSession` dans un dossier temporaire avec son propre kernel, un délai de 120 secondes et au plus cinq appels logiques. La revue reçoit le contrat, le candidat, le diff et les vérifications, sans le dialogue de l’auteur. Les appels réseau peuvent être retentés par le moteur. Le modèle est fixé pour le run. Les compteurs de tokens additionnent les usages des messages observés, cache compris. Les appels interrompus peuvent manquer. Le coût du chat pilote est séparé.

Ne donner aucune clé au REPL. Les rôles et les candidats exécutent du code local avec les droits de l’utilisateur. Le dossier temporaire et l’environnement filtré ne constituent pas une sandbox. Utiliser uniquement des exercices de confiance ou une machine jetable. Le contrôleur ne publie rien, ne touche pas aux fichiers source et ne crée aucune PR.

## Ce qui survit à la coupure

| Étape | Preuve conservée |
| --- | --- |
| `baseline` | Premier contre-exemple ou duplication du calcul |
| `implement` | Source du candidat et compteurs disponibles |
| `validate` | Nombre de vérifications ou détail du premier échec |
| `review` | Décision et motif de la seconde session |
| `deliver` | Diff sur target.py, empreinte SHA-256, compte et avis |

- Une base SQLite privée par identifiant dans `.harness-state/factory/<id>/`. Pour déplacer la racine, préciser `--root DOSSIER` avant la commande. Les bases contiennent du code et des avis en clair, hors journal de session et hors Git.
- Un verrou système empêche deux contrôleurs de traiter le même identifiant. Chaque début de tentative et chaque résultat sont enregistrés séparément. `inspect` indique l’étape, les horaires, le propriétaire actif, les tentatives et leur statut. `--detail all` inclut les anciennes preuves.
- `pause ID` prend effet à la prochaine frontière d’étape. Après une coupure, `resume ID` repart de la première étape inachevée. Les variables locales d’une cellule et les écritures temporaires sans remise sont perdues. Un arrêt brutal peut laisser un répertoire temporaire orphelin.
- Si l’issue d’un rôle réel est inconnue, vérifier la situation avant `resume ID --retry-unknown`. Un second appel peut être facturé. Un refus explicite de revue est un échec connu.
- `resume ID --from ÉTAPE` invalide cette étape et celles qui en dépendent. Leur historique reste accessible avec `current=false`. Changer l’exercice ou les scripts de l’atelier bloque la reprise pour éviter de mélanger les versions.
- Pas de service permanent, de réplication ni de reprise automatique après perte du disque. Les états sont locaux. Les contrôleurs sont indépendants et ne partagent pas de budget global.

## Exercices et portée des résultats

Les quatre fichiers de [QuixBugs](https://github.com/jkoppel/QuixBugs/tree/4257f44b0ff1181dedaedee6a447e133219fcebf/python_programs) sont repris sans modification sous [licence MIT](cases/quixbugs/LICENSE). La facture est un exercice original. Les oracles et réponses scénarisées sont locaux, visibles dans ce dépôt. Ce corpus sert à l’entraînement et au test de l’orchestration. Il ne fournit aucun score officiel ni évaluation à l’aveugle.

| Cas | Contrôle local |
| --- | --- |
| `quicksort`, `mergesort` | Pour chacun, 364 listes sur −1, 0, 1, de longueur 0 à 5 |
| `max_sublist_sum` | 364 listes, comparaison à une recherche exhaustive |
| `find_first_in_sorted` | 1 456 appels, quatre valeurs recherchées par liste triée, doublons compris |
| `invoice` | 808 appels, mêmes arrondis et libellés, contrôle syntaxique de la délégation à invoice |

Les vérifications portent aussi sur les signatures publiques. Elles ne prouvent ni la complexité asymptotique ni la correction sur toutes les entrées. Voir les [tests hors réseau](../../tests/factory-showcase.test.ts).

## Observer le travail depuis le chat

Ouvrir **Workflows** à côté de **Cellules** dans le fil. Le panneau affiche les exécutions de la conversation ouverte : la session et celles qu’elle reprend. Les autres sessions du dossier n’y figurent pas. Les exécutions sans session sont archivées et seulement comptées. Le filtre sépare les activités en cours, les pauses, les échecs et les workflows terminés. Un clic sur un nom ouvre sa chronologie. Déplier une étape pour consulter le contre-exemple, la modification proposée, les compteurs ou l’avis de revue selon les données disponibles. Les tentatives remplacées restent accessibles en bas de la fiche. Le panneau est en lecture seule.

Pour ajouter l’observation à un autre projet sous macOS ou Linux, copier le seul dossier [factory](.agents/skills/factory) dans `.agents/skills/` de ce projet. Aucun paquet Python supplémentaire. Dans le REPL, en partant de la racine de ce projet, essayer la cellule suivante.

```python
import sys
sys.path.insert(0, ".agents/skills/factory")
from templates.pipeline_monitor import monitor
from templates.review import review

alerts = monitor([200, 500, 503, 502, 200],
    lambda status: review(status, {"indisponible": lambda code: code == 503}),
    threshold=2, is_green=lambda status: status < 400)
print(alerts)
```

Le skill expose progressivement ses quatre exemples via son guide. Le décorateur facultatif `@observe(kind="workflow", name="…")` utilise le contexte d’appel pour rattacher les étapes, y compris dans les coroutines attendues. Les noms et les catégories sont visibles dans le dossier. Garder les secrets hors de ces champs. Les traces ne copient ni arguments, ni retours, ni texte des exceptions. Elles enregistrent les horaires, l’identité et le statut des appels dans `.harness-state/workflows/<session>/` quand elles tournent dans une session Octave qui garde une sauvegarde (chat, page web), sinon dans `.harness-state/workflows`, jusqu’à 256 appels par exécution. Une fermeture brutale laisse une trace interrompue. La reprise reste une capacité de la Factory SQLite. Le décorateur seul ne sait pas relancer une fonction.

Le panneau lit les deux formats sans importer de code du dossier ouvert. Il borne le nombre de journaux et la taille des extraits. Les preuves textuelles et les tokens concernent les exercices qui les publient. Une fonction Python annotée seule n’attribue aucun coût de modèle.

[Résultats de l’expérience sur l’adoption des annotations](experiments/README.md)

[Résultats de l’expérience sur la découverte, la composition et l’adaptation des quatre templates](experiments/composition/README.md)
