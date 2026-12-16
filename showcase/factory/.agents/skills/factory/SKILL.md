---
name: factory
description: Créer un workflow Python de correction, transformation, revue ou surveillance de pipeline, traiter des incidents, ou piloter les exercices Octave en arrière-plan.
---

# Factory

Les fonctions du dossier templates sont autonomes, synchrones et combinables. Lis uniquement les fichiers utiles à la tâche. Les exemples se lancent depuis la racine du projet avec `PYTHONPATH=.agents/skills/factory python -m templates.review` en remplaçant le nom du module au besoin.

- `templates/bugfix.py` propose `repair(value, check, propose, attempts=2)`. Vérifie la valeur initiale, puis chaque proposition. Le rappel propose reçoit la valeur et le rang, à partir de 1.
- `templates/refactor.py` propose `refactor(value, transform, invariant)`. Transforme une copie et vérifie l’équivalence avant/après.
- `templates/review.py` propose `review(value, checks)`. Rend un dictionnaire de verdicts pour des critères nommés.
- `templates/pipeline_monitor.py` propose `monitor(samples, on_failure, threshold=1, is_green=bool)`. Une alerte par incident après le seuil de défaillances, réarmement au vert.

Pour adapter les fonctions au métier, passe tes propres prédicats et transformations. Conserve les fonctions ordinaires pour les utilitaires. Les workflows et étapes significatives suivent la convention locale d’observation.

```python
import sys
sys.path.insert(0, ".agents/skills/factory")
from observe import observe
from templates.review import review

@observe(kind="workflow", name="Contrôle du lot")
def inspect_batch(rows):
    return review(rows, {"présent": bool, "complet": lambda xs: all(xs)})
```

Le décorateur accepte aussi les coroutines et les catégories libres comme `step` ou `validation`. Attends les enfants concurrents avant de quitter le parent. Les noms publics doivent rester sans secret. Les traces locales de métadonnées n’enregistrent ni arguments ni résultats. La reprise reste à la charge de l’application.

## Atelier Octave facultatif

La suite concerne uniquement le showcase quand `factory.py` existe dans le dossier courant.

Depuis ce dossier, donne un identifiant inédit à chaque essai. Une seule cellule suffit pour lancer le contrôleur. Rends la main sans attendre la fin.

```python
import sys, shlex
def factory(*args):
    return shlex.join([sys.executable, "factory.py", *args])
job = await process.start(factory("run", "tri-01", "quicksort", "--pace", "2"))
await job.notify_on_exit()
```

La notification est visible lors d'une prochaine inférence. Pour interroger le contrôleur même après la perte de `job`, reconstruis la fonction ci-dessus si nécessaire.

```python
import json, subprocess
def inspect_run(*args):
    return json.loads(subprocess.check_output([sys.executable, "factory.py", *args]))
print(inspect_run("list"))
print(inspect_run("inspect", "tri-01", "--detail", "validate"))
```

- Cas disponibles dans `factory.py run -h`. Les réponses sont scénarisées par défaut. Ne présente jamais un essai sans modèle comme une mesure de ses compétences.
- `pause ID` demande un arrêt après l'étape courante. `--pause-after implement` permet de préparer une pause au lancement.
- `job = await process.start(factory("resume", "tri-01"))` reprend la première étape inachevée. Si les tests échouent, lis le contre-exemple et repars avec `--from implement`. Pour proposer toi-même un fichier corrigé, ajoute `--candidate chemin.py`. Seules les tentatives `current` comptent.
- `baseline → implement → validate → review → deliver`. Inspecte `deliver` pour voir le diff et `implement` pour lire le candidat. Un refus de revue bloque la livraison.
- Un appel réel interrompu est d'issue inconnue. Signale le risque de double facturation avant de demander une nouvelle exécution. Le mode réel se lance depuis un terminal configuré, sans transmettre de clé au REPL. Voir README.md.
