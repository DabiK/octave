---
name: factory
description: Lancer un exercice de correction ou de refactorisation en fond, examiner ses preuves et reprendre une étape après une panne dans showcase/factory.
---

# Atelier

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
